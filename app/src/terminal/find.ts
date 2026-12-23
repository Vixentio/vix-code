// Find in a terminal (⌘F there) and the web addresses in its text. Pure: a terminal's rows come in as text with the
// column each letter starts at, and a line the terminal wrapped is read as one, so a word or an address across two rows
// is still found.

export interface Row {
  text: string;
  /** Continues the row above. */
  wrapped: boolean;
  /** The column of each character of `text`, when they aren't one column each (wide characters). */
  columns?: readonly number[];
}

/** A run of cells: where it starts and how many cells it covers, wrapped rows included (xterm's `select`). */
export interface Span { row: number; column: number; length: number }

/** The most matches a search keeps (the newest). */
export const MATCH_LIMIT = 2000;

interface Line { first: number; text: string; starts: number[] }

/** The unwrapped line that row `index` belongs to. */
function lineAt(rows: readonly Row[], index: number): Line {
  let first = index;
  while (first > 0 && rows[first]!.wrapped) first -= 1;
  let text = "";
  const starts: number[] = [];
  for (let row = first; row < rows.length && (row === first || rows[row]!.wrapped); row += 1) {
    starts.push(text.length);
    text += rows[row]!.text;
  }
  return { first, text, starts };
}

/** The cell a character of a line is in. */
function cellOf(rows: readonly Row[], line: Line, at: number): { row: number; column: number } {
  let offset = line.starts.length - 1;
  while (offset > 0 && line.starts[offset]! > at) offset -= 1;
  const inRow = at - line.starts[offset]!;
  const row = rows[line.first + offset]!;
  return { row: line.first + offset, column: row.columns?.[inRow] ?? inRow };
}

function span(rows: readonly Row[], line: Line, from: number, to: number, cols: number): Span {
  const start = cellOf(rows, line, from);
  const end = cellOf(rows, line, to - 1);
  return { row: start.row, column: start.column, length: (end.row - start.row) * cols + end.column - start.column + 1 };
}

export interface FindOptions { matchCase: boolean; pattern: boolean }

/** Every place `query` is in, top to bottom, letter case ignored unless asked; the newest `MATCH_LIMIT`. */
export function findInRows(rows: readonly Row[], query: string, cols: number, options: FindOptions = { matchCase: false, pattern: false }): Span[] {
  if (options.pattern) return findPattern(rows, query, cols, options.matchCase);
  const needle = options.matchCase ? query : query.toLowerCase();
  if (!needle) return [];
  const found: Span[] = [];
  for (let index = 0; index < rows.length;) {
    const line = lineAt(rows, index);
    const text = line.text.toLowerCase();
    // A letter that changes length in lower case (İ) would shift what follows it: such a line is searched as written.
    const hay = !options.matchCase && text.length === line.text.length ? text : line.text;
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      found.push(span(rows, line, at, at + needle.length, cols));
    }
    index = line.first + line.starts.length;
  }
  return found.slice(-MATCH_LIMIT);
}

/** The pattern read as JavaScript reads one, or null when it isn't one. */
export function patternOf(query: string, matchCase: boolean): RegExp | null {
  for (const flags of matchCase ? ["gu", "g"] : ["giu", "gi"]) {
    try { return new RegExp(query, flags); } catch { /* Read again without the stricter Unicode rules. */ }
  }
  return null;
}

/** A pattern can take forever on the wrong text, so the window runs this in a worker it can stop (findPattern.ts). */
function findPattern(rows: readonly Row[], query: string, cols: number, matchCase: boolean): Span[] {
  const pattern = query ? patternOf(query, matchCase) : null;
  if (!pattern) return [];
  const found: Span[] = [];
  for (let index = 0; index < rows.length;) {
    const line = lineAt(rows, index);
    // The terminal fills a row up with blanks: `$` means the end of what was printed.
    for (const match of line.text.trimEnd().matchAll(pattern)) {
      if (match[0]) found.push(span(rows, line, match.index, match.index + match[0].length, cols));
    }
    index = line.first + line.starts.length;
  }
  return found.slice(-MATCH_LIMIT);
}

/** Http and https addresses, without the punctuation of the sentence around them. */
const ADDRESS = /https?:\/\/[^\s"'<>`|\\^{}\u0000-\u001f]+/gi;

function trimmed(address: string): string {
  let text = address;
  for (;;) {
    const last = text[text.length - 1]!;
    if (".,;:!?*…".includes(last)) text = text.slice(0, -1);
    // A closing bracket the address didn't open belongs to the sentence.
    else if (last === ")" && text.split("(").length < text.split(")").length) text = text.slice(0, -1);
    else if (last === "]" && text.split("[").length < text.split("]").length) text = text.slice(0, -1);
    else return text;
  }
}

export interface Address extends Span { url: string }

/** The web addresses on the line row `index` belongs to. */
export function addressesAt(rows: readonly Row[], index: number, cols: number): Address[] {
  if (!rows[index]) return [];
  const line = lineAt(rows, index);
  return [...line.text.matchAll(ADDRESS)].flatMap((match) => {
    const url = trimmed(match[0]);
    if (!/^https?:\/\/[^/]/i.test(url)) return [];
    return [{ url, ...span(rows, line, match.index, match.index + url.length, cols) }];
  });
}
