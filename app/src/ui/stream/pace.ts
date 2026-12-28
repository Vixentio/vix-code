// How much of a message is drawn yet. The words themselves are never touched: this only answers how far into the exact text
// the page is, so what arrives in one piece is read as it comes and not as a block. Pure, with the time given to it.
//
// The more is waiting, the faster it goes, so it is never far behind; and it ends with the whole text, whatever came between.

/** At most one drawing in this many milliseconds. */
export const STEP = 33;
/** The first words are there at once, about this many characters of them. */
export const FIRST = 40;
/** A whole message up to this long is there at once. */
export const SHORT = 200;
/** One being written that is no longer than this when it comes into view is shown from its beginning; of a longer one, what is
 *  there is there. */
export const BEGINS = 400;
/** What is taller than a page is there at once: its end is what the view shows, and running through it only hurries by. */
export const LONG = 2_400;
/** Marks that wait for their other half are held back this far at most. */
export const HELD = 400;

/** While it's written: most of what waits is drawn in so many milliseconds, and never fewer characters in a second. */
const MOST = 190, LEAST = 240;
/** What is left of a whole message comes evenly, within so many seconds, and never slower than this. */
const REST = 0.45, EVEN = 600;

export interface Drawn {
  /** The text this is about. */
  text: string;
  /** How far the pace is. */
  at: number;
  /** How far the page is: at a word's end, and not in the middle of a mark. Never goes back while the text only grows. */
  to: number;
  /** Characters a second for what is left of a whole message; null while it is written. */
  rate: number | null;
}

/** All of it, but for half a mark at the end of what is still being written. */
export const all = (text: string, writing = false): Drawn => ({ text, at: text.length, to: writing ? calm(text, text.length) : text.length, rate: null });

/** From `at` on. `to`: so much is on the page. */
function from(text: string, at: number, to: number, writing: boolean): Drawn {
  const left = text.length - at;
  return !writing && left > LONG ? all(text) : drawn({ text, at, to, rate: writing ? null : Math.max(EVEN, left / REST) }, writing);
}

/** A message's beginning. `read`: its first words, read already while they were written. */
export function begin(text: string, writing: boolean, read = ""): Drawn {
  if ((!writing && !read && text.length <= SHORT) || !text.startsWith(read)) return all(text, writing);
  return from(text, Math.min(text.length, Math.max(read.length, wordEnd(text, FIRST))), read.length, writing);
}

/** Whether `text` is the same message further on. Words can change behind the reader while they are written: a secret is only
 *  known as one once it is long enough. */
export const goesOn = (before: Drawn, text: string, writing: boolean): boolean =>
  text.startsWith(before.text.slice(0, before.to)) || (writing && text.length >= before.to / 2);

/** The same message, longer or whole now. `read`: the words that came with it and were read while they were written. */
export function follow(before: Drawn, text: string, writing: boolean, read = ""): Drawn {
  let at = Math.min(before.at, text.length);
  if (read && text.startsWith(before.text)) {
    let next = before.text.length;
    while (next < text.length && /\s/.test(text[next]!)) next += 1;
    if (text.startsWith(read, next)) at = next + read.length;
  }
  return from(text, at, Math.min(before.to, text.length), writing);
}

/** `ms` later. */
export function step(now: Drawn, writing: boolean, ms: number): Drawn {
  const { text, rate } = now, left = text.length - now.at;
  const more = rate === null ? Math.max((LEAST * ms) / 1_000, left * (1 - Math.exp(-ms / MOST))) : (rate * ms) / 1_000;
  return drawn({ ...now, at: Math.min(text.length, now.at + more) }, writing);
}

/** Whether there is more to draw of what is known. */
export const behind = ({ text, at }: Drawn): boolean => at < text.length;

function drawn(now: Drawn, writing: boolean): Drawn {
  const { text, at } = now;
  if (!writing && at >= text.length) return { ...now, at: text.length, to: text.length };
  return { ...now, to: Math.max(now.to, calm(text, wordEnd(text, Math.floor(at)))) };
}

/** The end of the word at `at`. Where no space is near (Chinese, a long address) it's there as it is, never in half of a character. */
export function wordEnd(text: string, at: number): number {
  if (at >= text.length) return text.length;
  if (at > 0 && /\s/.test(text[at - 1]!)) return at;
  for (let end = at; end <= text.length && end - at <= 24; end += 1) if (end === text.length || /\s/.test(text[end]!)) return end;
  return /[\uDC00-\uDFFF]/.test(text[at]!) ? at + 1 : at;
}

const FENCE = /^[ \t>]*(`{3,}|~{3,})/gm;
/** A line that so far is only a mark: a heading's, a list's, a task's, a quote's, or a fence's. */
const MARK = /^[ \t]*(?:>[ \t]*)*(?:#{1,6}|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]?\]?)?|`{1,2}|~{1,2}|[-*_=](?:[ \t]*[-*_=])+)?[ \t]*$/;
const TABLE_ROW = /^[ \t]*\|/, TABLE_RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** `to`, or a little before it: where the text up to it ends in the middle of a link, a table's first lines, a formula or a mark
 *  with no words yet, those wait until they can be drawn as what they are. */
export function calm(text: string, to: number): number {
  // What the line before a break is can depend on the next one.
  while (to > 0 && text[to - 1] === "\n") to -= 1;
  const line = text.lastIndexOf("\n", to - 1) + 1, last = text.slice(line, to);
  // Before a line's own break, so no empty line stands there meanwhile.
  const before = (start: number) => (to - start > HELD ? to : Math.max(0, start && text[start - 1] === "\n" ? start - 1 : start));
  let open = "";
  FENCE.lastIndex = 0;
  for (let fence = FENCE.exec(text); fence && fence.index < line; fence = FENCE.exec(text)) {
    if (!open) open = fence[1]!;
    else if (fence[1]![0] === open[0] && fence[1]!.length >= open.length) open = "";
  }
  if (open) return /^[ \t]*[`~]+$/.test(last) ? before(line) : to;
  // A fence says its language on its own line.
  if (/^[ \t>]*(?:`{3,}|~{3,})/.test(last) || (last && MARK.test(last))) return before(line);
  if (TABLE_ROW.test(last)) {
    const rows = [last];
    let first = line;
    while (first > 0 && rows.length < 3) {
      const start = text.lastIndexOf("\n", first - 2) + 1, row = text.slice(start, first - 1);
      if (!TABLE_ROW.test(row)) break;
      rows.unshift(row);
      first = start;
    }
    // Its second line says that it is one: whole only once something comes after it.
    if (rows.length === 1 || (rows.length === 2 && TABLE_RULE.test(`${last.trim()}-`))) return before(first);
  }
  // The paragraph the line belongs to, for what can go over a line's end.
  const paragraph = Math.max(text.lastIndexOf("\n\n", to - 1) + 1, to - HELD), tail = text.slice(paragraph, to);
  // The last `$$` or `\\[` that begins a line, or `\\(`, with none that closes it.
  const parts = tail.split("$$"), formula = Math.max(parts.length % 2 ? -1 : tail.length - parts[parts.length - 1]!.length - 2,
    tail.lastIndexOf("\\[") > tail.lastIndexOf("\\]") ? tail.lastIndexOf("\\[") : -1);
  if (formula >= 0 && !tail.slice(tail.lastIndexOf("\n", formula) + 1, formula).trim()) return before(paragraph + formula);
  const inline = last.lastIndexOf("\\(");
  if (inline > last.lastIndexOf("\\)")) return before(line + inline);
  const link = /!?\[[^[\]\n]*(?:\]?|\]\([^()\n]*)$/.exec(last);
  // In a code span a bracket is a bracket.
  if (link && (last.slice(0, link.index).split("`").length - 1) % 2 === 0 && !(link[0].endsWith("]") && text[to] !== undefined && text[to] !== "(")) return before(line + link.index);
  return to;
}
